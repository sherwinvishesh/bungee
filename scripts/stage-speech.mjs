#!/usr/bin/env node
// Copies the speech library into build/speech/node_modules: sherpa-onnx-node and
// its prebuilt binary for this platform. The Bungee Dev staging and packaging
// take it from there, so the app carries only the one platform build it needs
// instead of every optional package npm installed.
//
// Skips the copy when build/speech already holds the same versions.
//
//   node scripts/stage-speech.mjs

import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build', 'speech');
const platform = process.platform === 'win32' ? 'win' : process.platform;
const native = `sherpa-onnx-${platform}-${process.arch}`;
const packages = ['sherpa-onnx-node', native];

const version = (name) => {
  const p = join(root, 'node_modules', name, 'package.json');
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')).version : null;
};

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
  cpSync(realpathSync(join(root, 'node_modules', p)), join(out, 'node_modules', p), { recursive: true, filter: (f) => !/\.(md|txt)$/i.test(f) || /licen[cs]e/i.test(f) });
}
// A package.json so require() resolves from this folder.
writeFileSync(join(out, 'package.json'), JSON.stringify({ name: 'bungee-speech-runtime', private: true }, null, 2) + '\n');
writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n');
console.log(`Staged the speech library (${packages.map((p) => `${p} ${marker.packages[p]}`).join(', ')}) in ${out}.`);
