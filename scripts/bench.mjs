#!/usr/bin/env node
// Builds the bench into build/bench/bench.cjs and runs it with the given options.
// See docs/bench/METHOD.md.
//
//   npm run bench -- --help
//   npm run bench -- --model ollama:qwen3-vl:2b-instruct --runs 3

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = join(root, 'build', 'bench', 'bench.cjs');
const version = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8')).version;

/** The commit the bench was built from, so a result can be traced to its code. */
function commit() {
  try {
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const head = git('rev-parse', '--short', 'HEAD');
    return git('status', '--porcelain') ? `${head} with local changes` : head;
  } catch {
    return null;
  }
}

const at = commit();
await build({
  bundle: true,
  logLevel: 'warning',
  sourcemap: 'linked',
  minify: false,
  legalComments: 'none',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: [],
  entryPoints: [join(root, 'packages', 'bench', 'src', 'main.ts')],
  outfile,
  define: {
    'process.env.BUNGEE_BUILD': JSON.stringify('dev'),
    BUNGEE_VERSION: JSON.stringify(at ? `${version} (${at})` : version),
  },
});

const args = process.argv.slice(2);
const named = (flag) => args.some((a) => a === flag || a.startsWith(`${flag}=`));
if (args[0] !== 'trace' && !named('--out')) args.push('--out', join(root, 'docs', 'bench'));
const run = spawnSync(process.execPath, [outfile, ...args], { stdio: 'inherit' });
process.exit(run.status ?? 1);
