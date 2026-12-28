#!/usr/bin/env node
// Builds what goes on npm: one package, bungee-irci, for Mac, Windows and Linux. It holds the bungee
// command as one file, the app's own parts for every system (release/parts, from scripts/package.mjs),
// and Bungee's source and guides. No dependencies and no install scripts. Nothing is published.
//
//   node scripts/pack-npm.mjs                       this version, for a release
//   node scripts/pack-npm.mjs --version 0.0.3       a version of its own, before the first release
//   node scripts/pack-npm.mjs --repo <owner/name>   with links to that repository, once it is public
//
// npm never lets a number be used twice, so a --version stays below the real one until the release.
// --dest <folder> writes the tarball somewhere other than ./release/. --systems darwin-arm64,... packs
// only those, for tests. The README marks what only one kind of package should say: <!-- live --> for
// one with a public repository, <!-- npm --> for one without.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'npm', 'bungee-irci');
const out = join(root, 'build', 'npm', 'bungee-irci');
const { values: opts } = parseArgs({ options: { version: { type: 'string' }, repo: { type: 'string' }, dest: { type: 'string' }, systems: { type: 'string' } } });
const release = resolve(opts.dest ?? join(root, 'release'));
if (opts.repo !== undefined && !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(opts.repo)) throw new Error(`--repo must look like owner/name, not ${opts.repo}.`);
const real = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')).version;
if (opts.version !== undefined && (!/^0\.0\.[1-9]\d*$/.test(opts.version) || opts.version === real)) throw new Error(`--version takes a number such as 0.0.3, below the real one (${real}), not ${opts.version}.`);
const version = opts.version ?? real;
/** Every system Bungee is built for, with the command that builds it. */
const SYSTEMS = { 'darwin-arm64': '', 'win32-x64': ' --windows', 'linux-x64': ' --linux', 'linux-arm64': ' --linux --arch arm64' };
const systems = opts.systems?.split(',') ?? Object.keys(SYSTEMS);
/** Everything but the app's parts. */
const LIMIT = 1024 * 1024;

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
mkdirSync(release, { recursive: true });

const pack = (folder) => JSON.parse(execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', release], { cwd: folder, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))[0];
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
if (opts.repo) {
  pkg.repository = { type: 'git', url: `git+https://github.com/${opts.repo}.git` };
  // The website, as the site itself gives its address; the repository's own page where there is no site.
  const site = /<link rel="canonical" href="(https:\/\/[^"]+)">/.exec(readFileSync(join(root, 'websites', 'index.html'), 'utf8'))?.[1];
  pkg.homepage = site ?? `https://github.com/${opts.repo}#readme`;
  pkg.bugs = { url: `https://github.com/${opts.repo}/issues` };
}
if (pkg.scripts || pkg.dependencies || pkg.optionalDependencies) throw new Error('The npm package must have no scripts and no dependencies.');
writeFileSync(join(out, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
writeFileSync(join(out, 'README.md'), readmeFor(opts.repo ? 'live' : 'npm', readFileSync(join(src, 'README.md'), 'utf8')).replaceAll('{{version}}', version));
copyFileSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
copyFileSync(join(root, 'NOTICE'), join(out, 'NOTICE'));
const shipped = shipApp() + shipSource() + shipDocs();

/** The app's parts for every system, all built from the same code. */
function shipApp() {
  const asar = createRequire(join(root, 'node_modules', 'electron-builder', 'package.json'))('@electron/asar');
  let files = 1;
  let first = null;
  for (const s of systems) {
    const from = join(root, 'release', 'parts', s);
    if (!existsSync(join(from, 'recipe.json'))) throw new Error(`There is no app for ${s} in release/parts. Run: node scripts/package.mjs${SYSTEMS[s] ?? ''}`);
    const recipe = JSON.parse(readFileSync(join(from, 'recipe.json'), 'utf8'));
    if (recipe.version !== real) throw new Error(`The app for ${s} is ${recipe.version}, not ${real}. Run: node scripts/package.mjs${SYSTEMS[s]}`);
    const code = join(from, recipe.entries.find((e) => e.path.endsWith('/app.asar')).own);
    const hash = createHash('sha256');
    for (const f of asar.listPackage(code).map((x) => x.replaceAll('\\', '/').slice(1)).filter((x) => x.startsWith('dist/')).sort()) if (!asar.statFile(code, f).files) hash.update(f).update(asar.extractFile(code, f));
    const same = hash.digest('hex');
    first ??= { s, same };
    if (first.same !== same) throw new Error(`The apps for ${first.s} and ${s} were not built from the same code. Run: node scripts/package.mjs${SYSTEMS[s]}`);
    cpSync(from, join(out, 'app', s), { recursive: true });
    files += readdirSync(from, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
  }
  writeFileSync(join(out, 'app', 'parts.json'), JSON.stringify({ version: real, systems }, null, 2) + '\n');
  return files;
}

/** Bungee's own source, as it is in git: the app, the engine, the desktop helpers and the command. Not the tests or the exams. */
function shipSource() {
  const parts = ['apps/desktop/src', 'apps/desktop/native', 'apps/desktop/package.json', ...['agents', 'cli', 'core', 'driver', 'mcp', 'providers', 'speech'].flatMap((p) => [`packages/${p}/src`, `packages/${p}/package.json`])];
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
console.log(`${tarball}
  ${t.entryCount} files, ${mb(statSync(tarball).size)} packed, ${mb(t.unpackedSize)} unpacked
  integrity ${t.integrity}
  Bungee ${real} for ${systems.join(', ')}`);
if (opts.systems === undefined) console.log(`
To publish it:
  npm publish ./${relative(root, tarball)} --access public`);
