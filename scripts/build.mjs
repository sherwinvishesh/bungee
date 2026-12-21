#!/usr/bin/env node
// Builds the desktop app into apps/desktop/dist: the main process, the engine
// (a utility process), the preloads, the window pages and the bungee command. The helper is built
// separately by scripts/build-helper.mjs.
//
//   node scripts/build.mjs            development build with source maps
//   node scripts/build.mjs --release  minified, no source maps

import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = join(root, 'apps', 'desktop');
const src = join(app, 'src');
const dist = join(app, 'dist');
const release = process.argv.includes('--release');

const PRELOADS = ['bar', 'overlay', 'approve', 'playground', 'settings', 'onboarding', 'report'];
const PAGES = ['bar', 'overlay', 'approve', 'playground', 'settings', 'onboarding', 'report'];

const common = {
  bundle: true,
  metafile: true,
  logLevel: 'warning',
  sourcemap: release ? false : 'linked',
  minify: release,
  legalComments: 'none',
  define: { 'process.env.BUNGEE_BUILD': JSON.stringify(release ? 'release' : 'dev') },
};

const node = { ...common, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'] };

const started = Date.now();
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const built = await Promise.all([
  build({ ...node, entryPoints: [join(src, 'main', 'entry.ts')], outfile: join(dist, 'main.cjs') }),
  build({ ...node, entryPoints: [join(src, 'engine', 'engine-main.ts')], outfile: join(dist, 'engine.cjs') }),
  ...PRELOADS.map((name) => build({ ...node, entryPoints: [join(src, 'preload', `${name}.ts`)], outfile: join(dist, `preload-${name}.cjs`) })),
  ...PAGES.map((name) =>
    build({ ...common, platform: 'browser', format: 'iife', target: 'chrome140', entryPoints: [join(src, 'renderer', name, 'main.ts')], outfile: join(dist, 'renderer', name, 'main.js') }),
  ),
]);

// The bungee command, as one file that runs on plain Node.
const cliPkg = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8'));
const cli = await build({
  ...node,
  external: [],
  entryPoints: [join(root, 'packages', 'cli', 'src', 'bin.ts')],
  outfile: join(root, 'packages', 'cli', 'dist', 'bungee.cjs'),
  banner: { js: '#!/usr/bin/env node' },
  define: { ...common.define, BUNGEE_VERSION: JSON.stringify(cliPkg.version) },
});
chmodSync(join(root, 'packages', 'cli', 'dist', 'bungee.cjs'), 0o755);

// Test code can drive this app and answer its approval prompts, so none of it may ship.
// The practice pages of `bungee selftest` may: they are pages, their own checks and a small server.
const PRACTICE = /packages\/bench\/gauntlet\/zoo\/(kit|server|web-\d+)\.ts$/;
if (release) {
  const forTests = [...built, cli].flatMap((b) => Object.values(b.metafile.outputs)).flatMap((o) => Object.entries(o.inputs)).filter(([path, i]) => i.bytesInOutput > 0 && /packages\/bench\/|bench-door/.test(path) && !PRACTICE.test(path));
  if (forTests.length > 0) {
    rmSync(dist, { recursive: true, force: true });
    console.error(`Test code would ship in this build: ${[...new Set(forTests.map(([p]) => p))].join(', ')}`);
    process.exit(1);
  }
}

for (const name of PAGES) {
  for (const file of ['index.html', 'style.css', 'capture.js']) {
    const from = join(src, 'renderer', name, file);
    if (existsSync(from)) cpSync(from, join(dist, 'renderer', name, file));
  }
}
cpSync(join(src, 'renderer', 'shared'), join(dist, 'renderer', 'shared'), { recursive: true });

const assets = join(app, 'assets');
if (existsSync(assets)) {
  mkdirSync(join(dist, 'assets'), { recursive: true });
  for (const f of readdirSync(assets)) if (!f.startsWith('.')) cpSync(join(assets, f), join(dist, 'assets', f), { recursive: true });
}

console.log(`Built ${release ? 'release' : 'development'} bundles in ${Date.now() - started} ms → ${dist}`);
