#!/usr/bin/env node
// Builds the bungee-irci npm package: the bungee command as one minified file,
// with no dependencies and no install scripts. Writes the tarball to ./release/.
//
//   node scripts/pack-npm.mjs                       for testing: no download address
//   node scripts/pack-npm.mjs --release <address> --repo <owner/name>
//                                                   for a release (scripts/release.mjs does this)
//   node scripts/pack-npm.mjs --early 0.0.1         to hold the name before the first release
//
// --release is where `bungee install` downloads the app from when it is given no address:
// the folder of a release, https only (http only on this computer, for tests). --repo
// fills in the package's repository, homepage and issues links. --list <file> is that release's
// bungee-release.json: its SHA-256 goes into the launcher, which then accepts no other list from
// the address. --dest <folder> writes
// the tarball somewhere other than ./release/. Nothing is published.
//
// --early writes to ./release/early/. It packs the same command under a version below the real one, with no download address. npm never
// lets a version number be used twice, so holding the name with the real number would spend it. The
// README marks what only one of the two should say: <!-- live --> and <!-- early --> blocks.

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
const { values: opts } = parseArgs({ options: { release: { type: 'string' }, repo: { type: 'string' }, list: { type: 'string' }, dest: { type: 'string' }, early: { type: 'string' } } });
// An early package stays out of ./release/, so it can never be taken for part of the release.
const release = resolve(opts.dest ?? join(root, 'release', ...(opts.early === undefined ? [] : ['early'])));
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
const real = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')).version;
if (opts.early !== undefined) {
  if (!/^0\.0\.[1-9]\d*$/.test(opts.early) || opts.early === real) throw new Error(`--early takes a version such as 0.0.1, below the real one (${real}), not ${opts.early}.`);
  if (opts.release || opts.repo) throw new Error('--early is for before there is a release: leave out --release and --repo.');
}
const version = opts.early ?? real;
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
writeFileSync(join(out, 'README.md'), readmeFor(opts.early ? 'early' : 'live', readFileSync(join(src, 'README.md'), 'utf8')));
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
copyFileSync(join(root, 'NOTICE'), join(out, 'NOTICE'));

/** The README with the blocks meant for this kind of package kept and the others left out. */
function readmeFor(kind, text) {
  const kept = text.replace(/<!-- (live|early) -->\n([\s\S]*?)<!-- \/\1 -->\n/g, (_, which, block) => (which === kind ? block : ''));
  if (/<!-- \/?(live|early) -->/.test(kept)) throw new Error('A block in npm/bungee-irci/README.md is not closed.');
  // Before the release the source and the website are not open to everyone, so an early page must not send people there.
  if (kind === 'early' && /github\.(com|io)|githubusercontent/.test(kept)) throw new Error('The early README links to a page that is not public yet.');
  return kept;
}

const size = statSync(join(out, 'bungee.cjs')).size;
if (size > LIMIT) throw new Error(`bungee.cjs is ${size} bytes, over the 1 MB limit.`);

const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', release], { cwd: out, encoding: 'utf8' }));
const t = packed[0];
const tarball = join(release, t.filename);
console.log(`${tarball}
  ${t.entryCount} files, ${(statSync(tarball).size / 1024).toFixed(0)} KB packed, ${(t.unpackedSize / 1024).toFixed(0)} KB unpacked
  integrity ${t.integrity}
  downloads the app from ${opts.release ?? 'nowhere by default (no --release given)'}`);
