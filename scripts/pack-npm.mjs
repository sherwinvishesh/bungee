#!/usr/bin/env node
// Builds what goes on npm. The launcher, bungee-irci, is the bungee command as one file, with
// Bungee's source and guides beside it, no dependencies and no install scripts.
//
//   node scripts/pack-npm.mjs                       for testing: no download address
//   node scripts/pack-npm.mjs --release <address> --repo <owner/name>
//                                                   for a release (scripts/release.mjs does this)
//   node scripts/pack-npm.mjs --npm 0.0.2           everything on npm: the launcher and the Mac app
//
// --release is where `bungee install` downloads the app from when it is given no address:
// the folder of a release, https only (http only on this computer, for tests). --repo
// fills in the package's repository, homepage and issues links. --list <file> is that release's
// bungee-release.json: its SHA-256 goes into the launcher, which then accepts no other list from
// the address. --dest <folder> writes
// the tarball somewhere other than ./release/. Nothing is published.
//
// --npm needs no public repository. It writes two packages to ./release/npm/: the Mac app as
// bungee-irci-darwin-arm64, and a launcher that downloads exactly that package and nothing else, by its
// size and SHA-256. Its version stays below the real one until the release: npm never lets a number be
// used twice. --registry <address> stands in for npm in tests. The README marks what only one kind of
// launcher should say: <!-- live --> and <!-- npm --> blocks.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'npm', 'bungee-irci');
const out = join(root, 'build', 'npm', 'bungee-irci');
const { values: opts } = parseArgs({ options: { release: { type: 'string' }, repo: { type: 'string' }, list: { type: 'string' }, dest: { type: 'string' }, npm: { type: 'string' }, registry: { type: 'string' } } });
// These stay out of ./release/ itself, so they can never be taken for part of the release.
const release = resolve(opts.dest ?? join(root, 'release', ...(opts.npm === undefined ? [] : ['npm'])));
/** A plain https address ending in a slash. Plain http is for tests on this computer. */
function address(option, value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new Error(`${option} ${value} is not a web address.`);
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (!(u.protocol === 'https:' || (u.protocol === 'http:' && loopback)) || u.username || u.password || u.search || u.hash) throw new Error(`${option} must be a plain https address, not ${value}.`);
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u.href;
}
if (opts.release !== undefined) opts.release = address('--release', opts.release);
if (opts.registry !== undefined && opts.npm === undefined) throw new Error('--registry belongs to --npm.');
const registry = address('--registry', opts.registry ?? 'https://registry.npmjs.org/');
if (opts.list !== undefined && !opts.release) throw new Error('--list belongs to a release address: pass --release too.');
const listSha = opts.list === undefined ? null : createHash('sha256').update(readFileSync(resolve(opts.list))).digest('hex');
if (opts.repo !== undefined && !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(opts.repo)) throw new Error(`--repo must look like owner/name, not ${opts.repo}.`);
const real = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')).version;
if (opts.npm !== undefined) {
  if (!/^0\.0\.[1-9]\d*$/.test(opts.npm) || opts.npm === real) throw new Error(`--npm takes a version such as 0.0.2, below the real one (${real}), not ${opts.npm}.`);
  if (opts.release || opts.repo) throw new Error('--npm is for before the repository is public: leave out --release and --repo.');
}
const version = opts.npm ?? real;
const LIMIT = 1024 * 1024;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
mkdirSync(release, { recursive: true });

const pack = (folder) => JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', release], { cwd: folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))[0];
const AUTHOR = 'Sherwin Vishesh Jathanna';
const app = opts.npm === undefined ? null : packApp();

/** The Mac app as a package of its own, so that nobody downloads 125 MB to read a help text. */
function packApp() {
  const name = 'bungee-irci-darwin-arm64';
  const zip = `Bungee-${real}-mac-arm64.zip`;
  const from = join(root, 'release', zip);
  if (!existsSync(from)) throw new Error(`There is no release/${zip}. Run node scripts/package.mjs first.`);
  const to = join(root, 'build', 'npm', name);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  try {
    linkSync(from, join(to, zip));
  } catch {
    copyFileSync(from, join(to, zip));
  }
  for (const f of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) copyFileSync(join(root, f), join(to, f));
  writeFileSync(join(to, 'package.json'), JSON.stringify({ name, version, description: `The Bungee ${real} app for Macs with Apple silicon. Install it with: npx bungee-irci`, license: 'Apache-2.0', author: AUTHOR, keywords: ['bungee', 'bungee-irci', 'macos'], files: [zip, 'THIRD_PARTY_NOTICES.md'], os: ['darwin'], cpu: ['arm64'] }, null, 2) + '\n');
  writeFileSync(join(to, 'README.md'), readFileSync(join(root, 'npm', name, 'README.md'), 'utf8').replaceAll('{{zip}}', zip).replaceAll('{{app}}', real));
  const t = pack(to);
  const bytes = readFileSync(join(release, t.filename));
  const file = { os: 'darwin', arch: 'arm64', name: t.filename, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
  return { name, tarball: join(release, t.filename), base: `${registry}${name}/-/`, list: JSON.stringify({ version: real, files: [file] }), file };
}

const result = await build({
  entryPoints: [join(root, 'packages', 'cli', 'src', 'bin.ts')],
  outfile: join(out, 'bungee.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  // Readable: whoever opens the package should find the program and not a wall of letters.
  minify: false,
  sourcemap: false,
  legalComments: 'none',
  banner: { js: '#!/usr/bin/env node' },
  define: { 'process.env.BUNGEE_BUILD': '"release"', BUNGEE_VERSION: JSON.stringify(version), ...(opts.release || app ? { BUNGEE_DEFAULT_RELEASE: JSON.stringify(app?.base ?? opts.release) } : {}), ...(app ? { BUNGEE_DEFAULT_RELEASE_LIST: JSON.stringify(app.list) } : {}), ...(listSha ? { BUNGEE_DEFAULT_RELEASE_SHA256: JSON.stringify(listSha) } : {}) },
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
writeFileSync(join(out, 'README.md'), readmeFor(opts.npm ? 'npm' : 'live', readFileSync(join(src, 'README.md'), 'utf8')).replaceAll('{{version}}', version));
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
copyFileSync(join(root, 'NOTICE'), join(out, 'NOTICE'));
const shipped = shipSource() + shipDocs();

/** Bungee's own source, as it is in git: the app, the engine, the desktop helpers and the command. Not the tests or the exams. */
function shipSource() {
  const parts = ['apps/desktop/src', 'apps/desktop/native', 'apps/desktop/package.json', ...['cli', 'core', 'driver', 'mcp', 'providers', 'speech'].flatMap((p) => [`packages/${p}/src`, `packages/${p}/package.json`])];
  const files = execFileSync('git', ['ls-files', '-z', ...parts], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (files.length < 150) throw new Error(`Only ${files.length} source files were found.`);
  for (const f of files) {
    mkdirSync(dirname(join(out, 'source', f)), { recursive: true });
    copyFileSync(join(root, f), join(out, 'source', f));
  }
  return files.length;
}

/** The guides, in one folder. A link to something that is not in the package becomes plain words. */
function shipDocs() {
  const docs = new Map([...execFileSync('git', ['ls-files', '-z', 'docs/guide', 'docs/setup'], { cwd: root, encoding: 'utf8' }).split('\0').filter((f) => f.endsWith('.md')).map((f) => [f, f.startsWith('docs/setup/') ? `setup-${basename(f)}` : basename(f)]), ...['ARCHITECTURE.md', 'CHANGELOG.md', 'CREDITS.md', 'PRIVACY.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md'].map((f) => [f, f]), ['docs/troubleshooting.md', 'troubleshooting.md']]);
  mkdirSync(join(out, 'docs'), { recursive: true });
  mkdirSync(join(out, 'assets'), { recursive: true });
  for (const [from, to] of docs) {
    const text = readFileSync(join(root, from), 'utf8').replace(/(!?)\[([^\]]*)\]\((?!https?:|mailto:|#)([^)\s#]+)(#[^)\s]*)?\)/g, (_, picture, words, target, at = '') => {
      const there = docs.get(relative(root, normalize(join(root, dirname(from), target))));
      return there && !picture ? `[${words}](${there}${at})` : words;
    });
    writeFileSync(join(out, 'docs', to), text);
  }
  for (const f of ['banner.svg', 'demo.svg']) copyFileSync(join(root, 'docs', 'assets', f), join(out, 'assets', f));
  return docs.size + 2;
}

/** The README with the blocks meant for this kind of package kept and the others left out. */
function readmeFor(kind, text) {
  const kept = text.replace(/<!-- (live|npm) -->\n([\s\S]*?)<!-- \/\1 -->\n/g, (_, which, block) => (which === kind ? block : ''));
  if (/<!-- \/?(live|npm) -->/.test(kept)) throw new Error('A block in npm/bungee-irci/README.md is not closed.');
  // Until the repository is public, a page that sends people there sends them to an error.
  if (kind === 'npm' && /github\.(com|io)|githubusercontent/.test(kept)) throw new Error('This README links to a page that is not public yet.');
  return kept;
}

const size = statSync(join(out, 'bungee.cjs')).size;
if (size > LIMIT) throw new Error(`bungee.cjs is ${size} bytes, over the 1 MB limit.`);

const t = pack(out);
const tarball = join(release, t.filename);
if (t.entryCount !== shipped + 5) throw new Error(`The package holds ${t.entryCount} files, not the ${shipped + 5} that were put in it.`);
const mb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024).toFixed(0)} KB`);
if (app) console.log(`${app.tarball}
  the Mac app, ${mb(app.file.size)}
  sha256 ${app.file.sha256}`);
console.log(`${tarball}
  ${t.entryCount} files, ${mb(statSync(tarball).size)} packed, ${mb(t.unpackedSize)} unpacked
  integrity ${t.integrity}
  downloads the app from ${app?.base ?? opts.release ?? 'nowhere by default (no --release given)'}`);
if (app && !opts.registry) console.log(`
Publish them in this order, the app first:
  npm publish ./${relative(root, app.tarball)} --access public
  npm publish ./${relative(root, tarball)} --access public`);
