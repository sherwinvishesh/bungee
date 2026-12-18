#!/usr/bin/env node
// Publishes the Mac app through Homebrew: a GitHub release with the zip, and a tap
// repository <owner>/homebrew-bungee holding Casks/bungee.rb. After it, anyone can run
//
//   brew install --cask <owner>/bungee/bungee
//
//   node scripts/release-homebrew.mjs          dry run: prints every command, runs none
//   node scripts/release-homebrew.mjs --go     runs them, stopping at the first failure
//
// Options:
//   --owner <login>   the GitHub account or organisation (default: gh api user --jq .login)
//   --name <repo>     the app's repository (default: bungee)
//
// Both repositories end up public, because Homebrew downloads without logging in.
// Do sections 1 and 6 of RELEASING.md first. The release is made from main as pushed,
// so --go stops if the working tree has changes that are not committed.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

let opts;
try {
  opts = parseArgs({ options: { go: { type: 'boolean', default: false }, owner: { type: 'string' }, name: { type: 'string', default: 'bungee' } } }).values;
} catch (e) {
  fail(`${e.message}\nUsage: node scripts/release-homebrew.mjs [--go] [--owner <login>] [--name <repo>]`);
}
const go = opts.go;
const name = opts.name;
if (!/^[A-Za-z0-9._-]+$/.test(name)) fail(`--name must be a repository name, not "${name}".`);

const version = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8')).version;
const cliVersion = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')).version;
const tag = `v${version}`;
const release = join(root, 'release');
const zip = join(release, `Bungee-${version}-mac-arm64.zip`);
const tarball = join(release, `bungee-irci-${cliVersion}.tgz`);
const manifest = join(release, 'bungee-release.json');
const sums = join(release, 'SHA256SUMS');
const rel = (p) => relative(root, p);

/** Quotes an argument for display, so a printed line can be pasted into a shell. */
const q = (a) => (/^[\w@%+=:,./<>-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);

/** Runs a command quietly. Its trimmed output, or null if it failed or is not installed. */
function read(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return r.status === 0 ? r.stdout.trim() : null;
}

function runStep(cmd) {
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) fail(`\nStopped: ${cmd.map(q).join(' ')} failed${r.error ? ` (${r.error.message})` : ` with exit code ${r.status}`}. Nothing after it was run.`);
}

console.log(go ? 'Publishing Bungee through Homebrew.\n' : 'Dry run: this prints the commands and runs none of them. Add --go to run them.\n');

// 1. gh must be logged in before anything else can be worked out.
console.log('1. Check that gh is logged in');
console.log('   $ gh auth status');
if (go) runStep(['gh', 'auth', 'status']);

let owner = opts.owner ?? read('gh', ['api', 'user', '--jq', '.login']);
if (!owner) {
  if (go) fail('Could not get your GitHub login from gh. Run gh auth login, or pass --owner <login>.');
  console.log('   gh is not installed or not logged in, so <owner> below stands for your GitHub login. Run gh auth login first.');
  owner = '<owner>';
} else if (!/^[A-Za-z0-9-]+$/.test(owner)) fail(`The GitHub login "${owner}" does not look like one.`);
const repo = `${owner}/${name}`;
const tapRepo = `${owner}/homebrew-bungee`;
const install = `brew install --cask ${owner}/bungee/bungee`;

// Things --go refuses to start with. All local; nothing here asks GitHub.
const problems = [];
if (version !== cliVersion) problems.push(`apps/desktop is version ${version} but packages/cli is ${cliVersion}. Set the same version everywhere (RELEASING.md section 3).`);
const dirty = read('git', ['status', '--porcelain']);
if (dirty === null) problems.push('This folder is not a git repository.');
else if (dirty) problems.push('The working tree has changes that are not committed. Commit them first: the release is made from main as pushed.');
const branch = read('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
if (branch !== 'main') problems.push(`The current branch is ${branch ?? 'unknown'}, not main.`);
const head = read('git', ['rev-parse', 'HEAD']);
const tagAt = read('git', ['rev-list', '-n', '1', `refs/tags/${tag}`]);
if (tagAt && tagAt !== head) problems.push(`The tag ${tag} already exists here and is not on the current commit. Bump the version, or move the tag yourself.`);
const origin = read('git', ['remote', 'get-url', 'origin']);
const originRepo = origin && /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(origin);
if (origin && (!originRepo || `${originRepo[1]}/${originRepo[2]}`.toLowerCase() !== repo.toLowerCase()) && owner !== '<owner>') problems.push(`The origin remote is ${origin}, not ${repo}. Pass --owner and --name to match it.`);
if (!existsSync(zip) && process.platform !== 'darwin') problems.push(`${rel(zip)} is missing and can only be built on macOS.`);
const listed = problems.map((p) => `  - ${p}`).join('\n');
if (go && problems.length) fail(`\nStopped before doing anything:\n${listed}`);

const protocol = read('gh', ['config', 'get', 'git_protocol']) === 'ssh' ? 'ssh' : 'https';
const remoteUrl = protocol === 'ssh' ? `git@github.com:${repo}.git` : `https://github.com/${repo}.git`;
const tapDir = go ? mkdtempSync(join(tmpdir(), 'bungee-tap-')) : join(tmpdir(), 'bungee-tap-XXXXXX');
// On exit rather than in a finally, so the clone also goes when a step stops the run.
if (go) process.on('exit', () => rmSync(tapDir, { recursive: true, force: true }));
const caskInTap = join(tapDir, 'Casks', 'bungee.rb');

/** PUBLIC, PRIVATE or INTERNAL; null when the repository does not exist (or GitHub could not be asked). */
const visibility = (r) => read('gh', ['repo', 'view', r, '--json', 'visibility', '--jq', '.visibility']);
let appRepoExisted = false;
let releaseExists = false;

/** Stops when a repository exists but Homebrew could not download from it. */
function mustBePublic(r) {
  const v = visibility(r);
  if (v && v !== 'PUBLIC') fail(`\nStopped: ${r} is ${v.toLowerCase()}. Homebrew cannot download from it. When RELEASING.md section 6 is done:\n  gh repo edit ${r} --visibility public --accept-visibility-change-consequences`);
}

// A build made before the last commit that changed what goes into it is stale: build again.
const APP_CODE = ['apps/desktop', 'packages', 'scripts/package.mjs', 'scripts/after-pack.cjs', 'scripts/build.mjs', 'scripts/build-helper.mjs', 'package-lock.json'];
const NPM_CODE = ['npm', 'packages/cli', 'scripts/pack-npm.mjs'];
function olderThanCode(file, paths) {
  const at = Number(read('git', ['log', '-1', '--format=%ct', '--', ...paths.filter((x) => existsSync(join(root, x)))]) ?? 0);
  return statSync(file).mtimeMs / 1000 < at;
}

// Each step: what it does, the command, and when it runs. `when` returns true to
// run, or the reason it is skipped. `local` ones are worked out in the dry run too.
const steps = [
  { say: 'Package the Mac app', cmd: ['node', 'scripts/package.mjs'], local: true, when: () => !existsSync(zip) || olderThanCode(zip, APP_CODE) || `${rel(zip)} is there and newer than the last change to the app` },
  { say: 'Pack the npm launcher', cmd: ['node', 'scripts/pack-npm.mjs'], local: true, when: () => !existsSync(tarball) || olderThanCode(tarball, NPM_CODE) || `${rel(tarball)} is there and newer than the last change to the launcher` },
  { say: 'Write the release list for the zip', cmd: ['node', 'scripts/release-manifest.mjs'] },
  {
    say: `Create the app repository ${repo}`,
    if: 'only if it does not exist yet',
    cmd: ['gh', 'repo', 'create', repo, '--public', '--description', 'An open-source desktop agent that can snap back what it did.', ...(origin ? [] : ['--source', '.', '--remote', 'origin'])],
    when: () => {
      appRepoExisted = visibility(repo) !== null;
      return !appRepoExisted || 'it exists';
    },
  },
  { say: 'Add it as the origin remote', if: 'only if the repository existed and there is no origin remote', cmd: ['git', 'remote', 'add', 'origin', remoteUrl], when: () => (appRepoExisted && !origin) || 'not needed' },
  { say: 'Check that it is public', fn: () => mustBePublic(repo), show: `gh repo view ${repo} --json visibility   (stops unless PUBLIC)` },
  { say: 'Push main', cmd: ['git', 'push', '-u', 'origin', 'main'] },
  { say: `Tag ${tag} on this commit`, cmd: ['git', 'tag', tag], local: true, when: () => !tagAt || 'the tag is there' },
  { say: `Push the tag`, cmd: ['git', 'push', 'origin', `refs/tags/${tag}`] },
  {
    say: `Check whether release ${tag} exists, and if so that it has this zip`,
    show: `gh release download ${tag} --repo ${repo} --pattern SHA256SUMS --output -   (stops if it differs from ${rel(sums)})`,
    fn: () => {
      if (read('gh', ['release', 'view', tag, '--repo', repo, '--json', 'tagName']) === null) return;
      const theirs = read('gh', ['release', 'download', tag, '--repo', repo, '--pattern', 'SHA256SUMS', '--output', '-']);
      const ours = readFileSync(sums, 'utf8').trim();
      if (theirs !== ours) fail(`\nStopped: release ${tag} exists with a different zip (or none). Its cask would not match. Bump the version, or delete the release with gh release delete ${tag} --repo ${repo} and run this again.`);
      console.log(`   Release ${tag} is there with this zip.`);
      releaseExists = true;
    },
  },
  {
    say: `Create release ${tag} with the zip, the release list, SHA256SUMS and the npm tarball`,
    if: 'only if the release does not exist yet',
    cmd: [
      'gh', 'release', 'create', tag, '--repo', repo, '--verify-tag', '--title', `Bungee ${version}`,
      '--notes', `Bungee ${version} for macOS 14 or later on Apple silicon. Install it with: ${install}. It is not notarised; the README says how to open it the first time. What changed is in CHANGELOG.md.`,
      rel(zip), rel(manifest), rel(sums), rel(tarball),
    ],
    when: () => !releaseExists || 'it exists with this zip',
  },
  { say: `Create the tap repository ${tapRepo}`, if: 'only if it does not exist yet', cmd: ['gh', 'repo', 'create', tapRepo, '--public', '--description', 'Homebrew tap for Bungee'], when: () => visibility(tapRepo) === null || 'it exists' },
  { say: 'Check that it is public', fn: () => mustBePublic(tapRepo), show: `gh repo view ${tapRepo} --json visibility   (stops unless PUBLIC)` },
  { say: 'Clone the tap into a temporary folder', cmd: ['gh', 'repo', 'clone', tapRepo, tapDir] },
  { say: 'Write the cask for this repository and this zip', cmd: ['node', 'scripts/homebrew-cask.mjs', '--repo', repo, '--out', caskInTap] },
  { say: 'Check the cask against the zip', cmd: ['node', 'scripts/homebrew-cask.mjs', '--check', '--out', caskInTap] },
  { say: 'Stage it', cmd: ['git', '-C', tapDir, 'add', 'Casks/bungee.rb'] },
  {
    say: 'Commit it',
    if: 'only if the cask changed',
    cmd: ['git', '-C', tapDir, 'commit', '-m', `bungee ${version}`],
    when: () => spawnSync('git', ['-C', tapDir, 'diff', '--cached', '--quiet']).status !== 0 || 'the tap already has this cask',
  },
  { say: 'Push the tap', cmd: ['git', '-C', tapDir, 'push', 'origin', 'HEAD:main'] },
];

for (const [i, s] of steps.entries()) {
  console.log(`\n${i + 2}. ${s.say}${s.if && !(s.local || go) ? ` (${s.if})` : ''}`);
  const verdict = s.when && (go || s.local) ? s.when() : true;
  if (verdict !== true) {
    console.log(`   skip: ${verdict}`);
    continue;
  }
  console.log(`   $ ${s.show ?? s.cmd.map(q).join(' ')}`);
  if (!go) continue;
  if (s.fn) s.fn();
  else runStep(s.cmd);
}

console.log(`\n${steps.length + 2}. Install it, on any Mac with Homebrew:\n   $ ${install}`);
if (go) console.log('\nDone. Try the install command above on a Mac without Bungee.');
else if (problems.length) console.log(`\nNothing was run. --go would stop before step 2, because:\n${listed}`);
else console.log('\nNothing was run. When this looks right: node scripts/release-homebrew.mjs --go');
