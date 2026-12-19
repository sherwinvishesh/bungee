#!/usr/bin/env node
// Bundles and runs the Gauntlet (packages/bench/gauntlet). For test use only: it is not
// part of any packaged build.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { build } from 'esbuild';

const root = join(import.meta.dirname, '..');
const outfile = join(root, 'build', 'gauntlet.mjs');
await build({ entryPoints: [join(root, 'packages', 'bench', 'gauntlet', 'main.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'bundle', external: ['playwright-core', 'electron'], logLevel: 'warning', banner: { js: "import { createRequire as cr } from 'node:module'; const require = cr(import.meta.url);" } });
const r = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: 'inherit', cwd: root });
process.exit(r.status ?? 1);
