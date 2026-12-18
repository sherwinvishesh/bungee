#!/usr/bin/env node
// Writes the release list the bungee launcher reads: bungee-release.json and
// SHA256SUMS, for the app builds in a folder (./release by default).
//
//   node scripts/release-manifest.mjs [folder]
//
// Build names follow scripts/package.mjs: Bungee-<version>-<mac|win|linux>-<arch>.<zip|AppImage>.

import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = resolve(process.argv[2] ?? join(root, 'release'));
const version = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8')).version;
const OS = { mac: 'darwin', win: 'win32', linux: 'linux' };
const NAME = /^Bungee-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(mac|win|linux)-(arm64|x64)\.(zip|AppImage)$/;

const sha256 = (p) =>
  new Promise((ok, fail) => {
    const h = createHash('sha256');
    createReadStream(p).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', fail);
  });

const files = [];
for (const name of readdirSync(dir).sort()) {
  const m = NAME.exec(name);
  if (!m) continue;
  if (m[1] !== version) {
    console.error(`Skipping ${name}: it is not version ${version}.`);
    continue;
  }
  const p = join(dir, name);
  files.push({ os: OS[m[2]], arch: m[3], name, sha256: await sha256(p), size: statSync(p).size });
}
if (!files.length) {
  console.error(`No Bungee ${version} builds in ${dir}. Run node scripts/package.mjs first.`);
  process.exit(1);
}
writeFileSync(join(dir, 'bungee-release.json'), JSON.stringify({ version, files }, null, 2) + '\n');
writeFileSync(join(dir, 'SHA256SUMS'), files.map((f) => `${f.sha256}  ${f.name}`).join('\n') + '\n');
for (const f of files) console.log(`${f.sha256}  ${f.name}  (${(f.size / 1048576).toFixed(1)} MB)`);
console.log(`Wrote bungee-release.json and SHA256SUMS in ${dir}`);
