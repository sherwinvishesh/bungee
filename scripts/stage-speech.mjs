#!/usr/bin/env node
// Copies the speech library into build/speech/node_modules: sherpa-onnx-node and
// its prebuilt binary for this platform. The Bungee Dev staging and packaging
// take it from there, so the app carries only the one platform build it needs
// instead of every optional package npm installed.
//
// Skips the copy when build/speech already holds the same versions.
//
//   node scripts/stage-speech.mjs
//   node scripts/stage-speech.mjs --windows   the Windows (x64) build, into build/speech-windows
//   node scripts/stage-speech.mjs --linux [--arch arm64]   a Linux build, into build/speech-linux-<arch>
//
// npm installs only this system's own build. Another one is fetched from npm when it is not
// there, and taken only if it matches the SHA-512 in package-lock.json.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32' || process.argv.includes('--windows');
const linux = !windows && process.argv.includes('--linux');
const asked = process.argv.includes('--arch') ? process.argv[process.argv.indexOf('--arch') + 1] : 'x64';
const out = join(root, 'build', windows ? 'speech-windows' : linux ? `speech-linux-${asked}` : 'speech');
const native = windows ? 'sherpa-onnx-win-x64' : linux ? `sherpa-onnx-linux-${asked}` : `sherpa-onnx-${process.platform}-${process.arch}`;
const packages = ['sherpa-onnx-node', native];
const fetched = join(root, 'build', 'fetched');

/** Where a package is: installed by npm, or fetched here for another system. */
const folder = (name) => [join(root, 'node_modules', name), join(fetched, name)].find((p) => existsSync(join(p, 'package.json'))) ?? null;
const version = (name) => {
  const p = folder(name);
  return p ? JSON.parse(readFileSync(join(p, 'package.json'), 'utf8')).version : null;
};

/** Downloads one package of the lockfile and checks it against the lockfile before unpacking it. */
async function fetchLocked(name) {
  const entry = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages[`node_modules/${name}`];
  if (!entry?.resolved || !entry.integrity?.startsWith('sha512-')) throw new Error(`${name} is not in package-lock.json.`);
  if (version(name) === entry.version) return;
  console.log(`Fetching ${name} ${entry.version} from npm`);
  const res = await fetch(entry.resolved, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok) throw new Error(`npm answered ${res.status} for ${name}.`);
  const body = Buffer.from(await res.arrayBuffer());
  if (`sha512-${createHash('sha512').update(body).digest('base64')}` !== entry.integrity) throw new Error(`${name} does not match package-lock.json. Nothing was unpacked.`);
  const to = join(fetched, name);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const tgz = join(fetched, `${name}.tgz`);
  writeFileSync(tgz, body);
  execFileSync('tar', ['-xzf', tgz, '--strip-components', '1', '-C', to]);
  rmSync(tgz);
}
if (windows || linux) await fetchLocked(native);

const missing = packages.filter((p) => !version(p));
if (missing.length > 0) {
  console.log(`No speech library to stage (${missing.join(', ')} not installed). Push-to-talk will say so in Settings.`);
  rmSync(out, { recursive: true, force: true });
  process.exit(0);
}

const marker = { packages: Object.fromEntries(packages.map((p) => [p, version(p)])) };
const markerPath = join(out, 'staged.json');
if (existsSync(markerPath) && readFileSync(markerPath, 'utf8') === JSON.stringify(marker, null, 2) + '\n') {
  console.log('Speech library already staged.');
  process.exit(0);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'node_modules'), { recursive: true });
for (const p of packages) {
  // Only what runs: no read-mes or examples.
  // The real folder, not a link to it: a link out of the app breaks its signature.
  cpSync(realpathSync(folder(p)), join(out, 'node_modules', p), { recursive: true, filter: (f) => !/\.(md|txt)$/i.test(f) || /licen[cs]e/i.test(f) });
}
// A package.json so require() resolves from this folder.
writeFileSync(join(out, 'package.json'), JSON.stringify({ name: 'bungee-speech-runtime', private: true }, null, 2) + '\n');
writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n');
console.log(`Staged the speech library (${packages.map((p) => `${p} ${marker.packages[p]}`).join(', ')}) in ${out}.`);
