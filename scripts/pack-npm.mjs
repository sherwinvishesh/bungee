#!/usr/bin/env node
// Builds the bungee-irci npm package: the bungee command as one minified file,
// with no dependencies and no install scripts. Writes the tarball to ./release/.
//
//   node scripts/pack-npm.mjs                       for testing: no download address
//   node scripts/pack-npm.mjs --release <address> --repo <owner/name>
//                                                   for a release (scripts/release.mjs does this)
//
// --release is where `bungee install` downloads the app from when it is given no address:
// the folder of a release, https only (http only on this computer, for tests). --repo
// fills in the package's repository, homepage and issues links. --list <file> is that release's
// bungee-release.json: its SHA-256 goes into the launcher, which then accepts no other list from
// the address. --dest <folder> writes
// the tarball somewhere other than ./release/. Nothing is published.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'npm', 'bungee-irci');
const out = join(root, 'build', 'npm', 'bungee-irci');
const { values: opts } = parseArgs({ options: { release: { type: 'string' }, repo: { type: 'string' }, list: { type: 'string' }, dest: { type: 'string' } } });
const release = resolve(opts.dest ?? join(root, 'release'));
if (opts.release !== undefined) {
  let u;
  try {
    u = new URL(opts.release);
  } catch {
    throw new Error(`--release ${opts.release} is not a web address.`);
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback)) || u.username || u.password || u.search || u.hash) throw new Error(`--release must be a plain https address, not ${opts.release}.`);
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  opts.release = u.href;
}
if (opts.list !== undefined && !opts.release) throw new Error('--list belongs to a release address: pass --release too.');
const listSha = opts.list === undefined ? null : createHash('sha256').update(readFileSync(resolve(opts.list))).digest('hex');
if (opts.repo !== undefined && !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(opts.repo)) throw new Error(`--repo must look like owner/name, not ${opts.repo}.`);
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
  define: { 'process.env.BUNGEE_BUILD': '"release"', BUNGEE_VERSION: JSON.stringify(version), ...(opts.release ? { BUNGEE_DEFAULT_RELEASE: JSON.stringify(opts.release) } : {}), ...(listSha ? { BUNGEE_DEFAULT_RELEASE_SHA256: JSON.stringify(listSha) } : {}) },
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
if (opts.repo) {
  pkg.repository = { type: 'git', url: `git+https://github.com/${opts.repo}.git` };
  pkg.homepage = `https://github.com/${opts.repo}#readme`;
  pkg.bugs = { url: `https://github.com/${opts.repo}/issues` };
}
if (pkg.scripts || pkg.dependencies || pkg.optionalDependencies) throw new Error('The npm package must have no scripts and no dependencies.');
writeFileSync(join(out, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
copyFileSync(join(src, 'README.md'), join(out, 'README.md'));
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
copyFileSync(join(root, 'NOTICE'), join(out, 'NOTICE'));

const size = statSync(join(out, 'bungee.cjs')).size;
if (size > LIMIT) throw new Error(`bungee.cjs is ${size} bytes, over the 1 MB limit.`);

const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', release], { cwd: out, encoding: 'utf8' }));
const t = packed[0];
const tarball = join(release, t.filename);
console.log(`${tarball}
  ${t.entryCount} files, ${(statSync(tarball).size / 1024).toFixed(0)} KB packed, ${(t.unpackedSize / 1024).toFixed(0)} KB unpacked
  integrity ${t.integrity}
  downloads the app from ${opts.release ?? 'nowhere by default (no --release given)'}`);
