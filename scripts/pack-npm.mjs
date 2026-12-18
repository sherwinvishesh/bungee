#!/usr/bin/env node
// Builds the bungee-irci npm package: the bungee command as one minified file,
// with no dependencies and no install scripts. Writes the tarball to ./release/.
//
//   node scripts/pack-npm.mjs
//
// Nothing is published. See RELEASING.md for npm publish.

import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'npm', 'bungee-irci');
const out = join(root, 'build', 'npm', 'bungee-irci');
const release = join(root, 'release');
const version = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')).version;
const LIMIT = 1024 * 1024;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
mkdirSync(release, { recursive: true });

const result = await build({
  entryPoints: [join(root, 'packages', 'cli', 'src', 'bin.ts')],
  outfile: join(out, 'bungee.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  banner: { js: '#!/usr/bin/env node' },
  define: { 'process.env.BUNGEE_BUILD': '"release"', BUNGEE_VERSION: JSON.stringify(version) },
  metafile: true,
  logLevel: 'warning',
});
chmodSync(join(out, 'bungee.cjs'), 0o755);

// Everything inside must be Bungee's own code: no third-party libraries to credit, no Electron.
const inputs = Object.keys(result.metafile.inputs);
const foreign = inputs.filter((p) => p.includes('node_modules/'));
if (foreign.length) throw new Error(`The command bundles third-party code: ${foreign.slice(0, 5).join(', ')}`);

const pkg = JSON.parse(readFileSync(join(src, 'package.template.json'), 'utf8'));
pkg.version = version;
if (pkg.scripts || pkg.dependencies || pkg.optionalDependencies) throw new Error('The npm package must have no scripts and no dependencies.');
writeFileSync(join(out, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
copyFileSync(join(src, 'README.md'), join(out, 'README.md'));
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE'));

const size = statSync(join(out, 'bungee.cjs')).size;
if (size > LIMIT) throw new Error(`bungee.cjs is ${size} bytes, over the 1 MB limit.`);

const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', release], { cwd: out, encoding: 'utf8' }));
const t = packed[0];
const tarball = join(release, t.filename);
console.log(`${tarball}
  ${t.entryCount} files, ${(statSync(tarball).size / 1024).toFixed(0)} KB packed, ${(t.unpackedSize / 1024).toFixed(0)} KB unpacked
  integrity ${t.integrity}`);
