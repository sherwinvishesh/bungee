#!/usr/bin/env node
// Publishes Bungee: a GitHub release that holds the Mac app, and the bungee-irci
// launcher on npm, packed so that it downloads the app from that release. After it,
// anyone on a Mac with Apple silicon can run
//
//   npx bungee-irci
//
//   node scripts/release.mjs                 dry run: prints every command, runs none
//   node scripts/release.mjs --go            runs them, stopping at the first failure
//   node scripts/release.mjs --homebrew      also a Homebrew tap, <owner>/homebrew-bungee
//
// Options:
//   --owner <login>   the GitHub account or organisation (default: gh api user --jq .login)
//   --name <repo>     the app's repository (default: bungee)
//
// The repository is public, because the launcher downloads the app without logging in.
// Do sections 1 to 3 of RELEASING.md first. The release is made from this commit as pushed,
// so --go stops if the working tree has changes that are not committed. Nothing public
// happens before every check has passed.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

let opts;
try {
  opts = parseArgs({
    options: { go: { type: 'boolean', default: false }, homebrew: { type: 'boolean', default: false }, owner: { type: 'string' }, name: { type: 'string', default: 'bungee' } },
  }).values;
} catch (e) {
  fail(`${e.message}\nUsage: node scripts/release.mjs [--go] [--homebrew] [--owner <login>] [--name <repo>]`);
}
const go = opts.go;
const name = opts.name;
if (!/^[A-Za-z0-9._-]+$/.test(name)) fail(`--name must be a repository name, not "${name}".`);

const version = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8')).version;
const cliVersion = JSON.parse(readFileSync(join(root, 'packages', 'cli', 'package.json'), 'utf8')).version;
const npmName = JSON.parse(readFileSync(join(root, 'npm', 'bungee-irci', 'package.template.json'), 'utf8')).name;
const tag = `v${version}`;
const release = join(root, 'release');
const zip = join(release, `Bungee-${version}-mac-arm64.zip`);
const tarball = join(release, `${npmName}-${cliVersion}.tgz`);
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

console.log(go ? `Publishing Bungee ${version}${opts.homebrew ? ' (npm and Homebrew)' : ' (npm)'}.\n` : 'Dry run: this prints the commands and runs none of them. Add --go to run them.\n');

// 1. gh and npm must be logged in before anything else can be worked out.
console.log('1. Check that gh and npm are logged in');
console.log('   $ gh auth status');
console.log('   $ npm whoami');
if (go) runStep(['gh', 'auth', 'status']);
const npmUser = go ? read('npm', ['whoami']) : null;
if (go && !npmUser) fail('\nStopped: npm is not logged in. Run npm login (with two-factor authentication on), then this again.');
if (npmUser) console.log(`   npm: ${npmUser}`);

let owner = opts.owner ?? read('gh', ['api', 'user', '--jq', '.login']);
if (!owner) {
  if (go) fail('Could not get your GitHub login from gh. Run gh auth login, or pass --owner <login>.');
  console.log('   gh is not installed or not logged in, so <owner> below stands for your GitHub login. Run gh auth login first.');
  owner = '<owner>';
} else if (!/^[A-Za-z0-9-]+$/.test(owner)) fail(`The GitHub login "${owner}" does not look like one.`);
const repo = `${owner}/${name}`;
const tapRepo = `${owner}/homebrew-bungee`;
const releaseUrl = `https://github.com/${repo}/releases/download/${tag}/`;
const installs = [`npx ${npmName}`, ...(opts.homebrew ? [`brew install --cask ${owner}/bungee/bungee`] : [])];

// Things --go refuses to start with. Nothing here changes anything.
const problems = [];
if (version !== cliVersion) problems.push(`apps/desktop is version ${version} but packages/cli is ${cliVersion}. Set the same version everywhere (RELEASING.md section 3).`);
const dirty = read('git', ['status', '--porcelain']);
if (dirty === null) problems.push('This folder is not a git repository.');
else if (dirty) problems.push('The working tree has changes that are not committed. Commit them first: the release is made from main as pushed.');
const head = read('git', ['rev-parse', 'HEAD']);
// What is released is this commit, pushed to the repository's main branch, whatever the branch is called here.
// If the repository already has a main branch, this commit must be it or come after it: nothing is ever forced.
const theirMain = read('git', ['ls-remote', 'origin', 'refs/heads/main'])?.split(/\s+/)[0] || null;
if (theirMain && head && theirMain !== head && read('git', ['merge-base', '--is-ancestor', theirMain, head]) === null) {
  problems.push(`The repository's main branch (${theirMain.slice(0, 7)}) is not part of this commit's history (${head.slice(0, 7)}). Check out the branch that follows origin/main, pull, and run this again. Do not force a push.`);
}
const tagAt = read('git', ['rev-list', '-n', '1', `refs/tags/${tag}`]);
if (tagAt && tagAt !== head) problems.push(`The tag ${tag} already exists here and is not on the current commit. Bump the version, or move the tag yourself.`);
const origin = read('git', ['remote', 'get-url', 'origin']);
const originRepo = origin && /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(origin);
if (origin && (!originRepo || `${originRepo[1]}/${originRepo[2]}`.toLowerCase() !== repo.toLowerCase()) && owner !== '<owner>') problems.push(`The origin remote is ${origin}, not ${repo}. Pass --owner and --name to match it.`);
if (!existsSync(zip) && process.platform !== 'darwin') problems.push(`${rel(zip)} is missing and can only be built on macOS.`);

// The npm name: free, or already this npm account's. Asked anonymously in the dry run.
let npmPublished = false;
const versionsJson = read('npm', ['view', npmName, 'versions', '--json']);
if (versionsJson === null) console.log(`   ${npmName} is not on npm yet: the name is free.`);
else {
  const versions = [JSON.parse(versionsJson)].flat();
  npmPublished = versions.includes(cliVersion);
  const maintainers = [JSON.parse(read('npm', ['view', npmName, 'maintainers', '--json']) ?? '[]')].flat().map((m) => (typeof m === 'string' ? m.split(' ')[0] : m.name));
  console.log(`   ${npmName} is on npm (versions ${versions.join(', ')}; maintainers ${maintainers.join(', ')}).`);
  if (npmUser && !maintainers.includes(npmUser)) problems.push(`The npm name ${npmName} belongs to ${maintainers.join(', ')}, not to ${npmUser}. Rename the package in npm/bungee-irci/package.template.json.`);
}

const listed = problems.map((p) => `  - ${p}`).join('\n');
if (go && problems.length) fail(`\nStopped before doing anything:\n${listed}`);

const protocol = read('gh', ['config', 'get', 'git_protocol']) === 'ssh' ? 'ssh' : 'https';
const remoteUrl = protocol === 'ssh' ? `git@github.com:${repo}.git` : `https://github.com/${repo}.git`;
const tapDir = go && opts.homebrew ? mkdtempSync(join(tmpdir(), 'bungee-tap-')) : join(tmpdir(), 'bungee-tap-XXXXXX');
// On exit rather than in a finally, so the clone also goes when a step stops the run.
if (go && opts.homebrew) process.on('exit', () => rmSync(tapDir, { recursive: true, force: true }));
const caskInTap = join(tapDir, 'Casks', 'bungee.rb');

/** PUBLIC, PRIVATE or INTERNAL; null when the repository does not exist (or GitHub could not be asked). */
const visibility = (r) => read('gh', ['repo', 'view', r, '--json', 'visibility', '--jq', '.visibility']);
let appRepoExisted = false;
let releaseExists = false;

/** Stops when a repository exists but nobody could download from it without logging in. */
function mustBePublic(r) {
  const v = visibility(r);
  if (v && v !== 'PUBLIC') fail(`\nStopped: ${r} is ${v.toLowerCase()}, so nobody could download from it without logging in. When RELEASING.md section 6 is done:\n  gh repo edit ${r} --visibility public --accept-visibility-change-consequences`);
}

/** Reads the release list and the zip's size from GitHub, as the launcher will. Retries while GitHub catches up. */
/** A launcher accepts only the list it was published with. One that is out can't be changed, so a new zip needs a new version. */
function checkPublishedLauncher() {
  const to = mkdtempSync(join(tmpdir(), 'bungee-npm-'));
  try {
    const packed = read('npm', ['pack', `${npmName}@${cliVersion}`, '--pack-destination', to, '--silent']);
    if (packed === null) fail(`\nStopped: could not download ${npmName} ${cliVersion} from npm to look at it.`);
    const code = gunzipSync(readFileSync(join(to, packed.split('\n').at(-1))));
    const ours = createHash('sha256').update(readFileSync(manifest)).digest('hex');
    if (!code.includes(ours)) fail(`\nStopped: ${npmName} ${cliVersion} on npm was published with another release list, so it would refuse this zip for everyone. Bump the version (RELEASING.md section 3) and release that.`);
    console.log(`   ${npmName} ${cliVersion} on npm accepts this release.`);
  } finally {
    rmSync(to, { recursive: true, force: true });
  }
}

async function checkDownload() {
  const ours = JSON.parse(readFileSync(manifest, 'utf8'));
  const file = ours.files.find((f) => f.os === 'darwin' && f.arch === 'arm64');
  let last = '';
  for (let i = 0; i < 6; i++) {
    if (i) await new Promise((r) => setTimeout(r, 5000));
    try {
      const m = await fetch(new URL('bungee-release.json', releaseUrl));
      if (!m.ok) throw new Error(`the release list answered ${m.status}`);
      // Byte for byte: the launcher carries the hash of this very file and accepts no other.
      if (!Buffer.from(await m.arrayBuffer()).equals(readFileSync(manifest))) fail(`\nStopped: the release list at ${releaseUrl} is not the one in ${rel(manifest)}. Nothing was published to npm.`);
      const z = await fetch(new URL(file.name, releaseUrl));
      if (!z.ok || !z.body) throw new Error(`the zip answered ${z.status}`);
      const hash = createHash('sha256');
      for await (const chunk of z.body) hash.update(chunk);
      if (hash.digest('hex') !== file.sha256) fail(`\nStopped: the zip at ${releaseUrl} is not the one in ${rel(manifest)}. Nothing was published to npm.`);
      console.log(`   The release list and the ${(file.size / 1e6).toFixed(1)} MB zip download from GitHub, and their checksums match.`);
      return;
    } catch (e) {
      last = e.message;
    }
  }
  fail(`\nStopped: the app does not download from ${releaseUrl} (${last}). Nothing was published to npm.`);
}

// A build made before the last commit that changed what goes into it is stale: build again.
const APP_CODE = ['apps/desktop', 'packages', 'scripts/package.mjs', 'scripts/after-pack.cjs', 'scripts/build.mjs', 'scripts/build-helper.mjs', 'package-lock.json'];
function olderThanCode(file, paths) {
  const at = Number(read('git', ['log', '-1', '--format=%ct', '--', ...paths.filter((x) => existsSync(join(root, x)))]) ?? 0);
  return statSync(file).mtimeMs / 1000 < at;
}

const notes = `Bungee ${version} for macOS 14 or later on Apple silicon. Install it with: ${installs.join(', or ')}. It is not notarised; the README says how to open it the first time. What changed is in CHANGELOG.md.`;

const homebrewSteps = [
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

// Each step: what it does, the command, and when it runs. `when` returns true to
// run, or the reason it is skipped. `local` ones are worked out in the dry run too.
const steps = [
  { say: 'Package the Mac app', cmd: ['node', 'scripts/package.mjs'], local: true, when: () => !existsSync(zip) || olderThanCode(zip, APP_CODE) || `${rel(zip)} is there and newer than the last change to the app` },
  { say: 'Write the release list for the zip', cmd: ['node', 'scripts/release-manifest.mjs'] },
  { say: 'Pack the npm launcher for this release', cmd: ['node', 'scripts/pack-npm.mjs', '--release', releaseUrl, '--repo', repo, '--list', rel(manifest)] },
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
  {
    say: `Check that the ${npmName} ${cliVersion} already on npm accepts this release`,
    if: 'only if that version is on npm',
    show: `npm pack ${npmName}@${cliVersion}   (stops if it was published with another release list)`,
    fn: checkPublishedLauncher,
    when: () => npmPublished || 'it is not on npm yet',
  },
  { say: 'Push this commit to main', cmd: ['git', 'push', 'origin', 'HEAD:refs/heads/main'] },
  { say: `Tag ${tag} on this commit`, cmd: ['git', 'tag', tag], local: true, when: () => !tagAt || 'the tag is there' },
  { say: `Push the tag`, cmd: ['git', 'push', 'origin', `refs/tags/${tag}`] },
  {
    say: `Check whether release ${tag} exists, and if so that it has this zip`,
    show: `gh release download ${tag} --repo ${repo} --pattern SHA256SUMS --output -   (stops if it differs from ${rel(sums)})`,
    fn: () => {
      if (read('gh', ['release', 'view', tag, '--repo', repo, '--json', 'tagName']) === null) return;
      const theirs = read('gh', ['release', 'download', tag, '--repo', repo, '--pattern', 'SHA256SUMS', '--output', '-']);
      const ours = readFileSync(sums, 'utf8').trim();
      if (theirs !== ours) fail(`\nStopped: release ${tag} exists with a different zip (or none). Bump the version, or delete the release with gh release delete ${tag} --repo ${repo} and run this again.`);
      console.log(`   Release ${tag} is there with this zip.`);
      releaseExists = true;
    },
  },
  {
    say: `Create release ${tag} with the zip, the release list, SHA256SUMS and the npm tarball`,
    if: 'only if the release does not exist yet',
    cmd: ['gh', 'release', 'create', tag, '--repo', repo, '--verify-tag', '--title', `Bungee ${version}`, '--notes', notes, rel(zip), rel(manifest), rel(sums), rel(tarball)],
    when: () => !releaseExists || 'it exists with this zip',
  },
  { say: 'Check that the app downloads from the release, as the launcher will', fn: checkDownload, show: `fetch ${releaseUrl}bungee-release.json and the zip   (stops if either is missing or different)` },
  ...(opts.homebrew ? homebrewSteps : []),
  {
    say: `Publish ${npmName} ${cliVersion} to npm`,
    if: 'only if this version is not on npm yet; npm may ask for your one-time code',
    // The full path: npm reads "release/name.tgz" as a GitHub repository called release/name.tgz.
    cmd: ['npm', 'publish', tarball, '--access', 'public'],
    when: () => !npmPublished || `${npmName} ${cliVersion} is already on npm`,
  },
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
  if (s.fn) await s.fn();
  else runStep(s.cmd);
}

console.log(`\n${steps.length + 2}. Install it, on a Mac with Apple silicon:\n${installs.map((c) => `   $ ${c}`).join('\n')}`);
if (go) console.log('\nDone. Try the install command above on a Mac without Bungee.');
else if (problems.length) console.log(`\nNothing was run. --go would stop before step 2, because:\n${listed}`);
else console.log(`\nNothing was run. When this looks right: node scripts/release.mjs --go${opts.homebrew ? ' --homebrew' : ''}`);
